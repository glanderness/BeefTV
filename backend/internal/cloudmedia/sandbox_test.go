package cloudmedia

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/skills"
)

type fakeSandboxSpace struct {
	cred       beeftv.Credential
	registered []string
	gotTeamID  string
	gotMax     int64
}

func (f *fakeSandboxSpace) ResolveMediaCredential(_ context.Context, _, _ string) (beeftv.Credential, string, error) {
	return f.cred, "user:u1", nil
}

func (f *fakeSandboxSpace) RegisterUploadedBlob(_ context.Context, _, teamID, shaHex, objectKey, mimeType string, sizeBytes, maxBytes int64, _ string) (*model.Resource, error) {
	f.gotTeamID = teamID
	f.gotMax = maxBytes
	f.registered = append(f.registered, shaHex+":"+objectKey)
	return &model.Resource{
		ID:       "res_out_1",
		MimeType: mimeType,
		Size:     sizeBytes,
	}, nil
}

func TestSandboxExecutorRunsAndRegistersOutputs(t *testing.T) {
	var gotAuth string
	var gotTeam string
	var gotReq sandboxRunRequestDTO

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != sandboxRunPath {
			http.NotFound(w, r)
			return
		}
		gotAuth = r.Header.Get("Authorization")
		gotTeam = r.Header.Get(beeftv.TeamIDHeader)
		if err := json.NewDecoder(r.Body).Decode(&gotReq); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"success":true,"data":{"exit_code":0,"timed_out":false,"duration_ms":123,"stdout":"ok\n","stderr":"","output_files":[{"path":"out.json","size":42,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","object_key":"sync/blobs/u1/aaa","mime_type":"application/json"}]}}`))
	}))
	defer srv.Close()

	space := &fakeSandboxSpace{
		cred: beeftv.Credential{
			BaseURL:      srv.URL,
			APIKey:       "sk-test-token",
			ActiveTeamID: "team_1",
		},
	}
	exec := NewSandboxExecutor(space, srv.Client(), true)
	res, err := exec.ExecuteRemoteScript(context.Background(), skills.RemoteScriptRequest{
		UserID:       "u1",
		CanvasID:     "c1",
		ProposalID:   "sp-1",
		Interpreter:  "python3",
		ScriptPath:   "scripts/check.py",
		Files:        []skills.RemoteScriptFile{{Path: "scripts/check.py", Data: []byte("print('ok')")}},
		Args:         []string{"--fast"},
		Stdin:        "input",
		TimeoutSec:   30,
		UseOutputDir: true,
	})
	if err != nil {
		t.Fatalf("ExecuteRemoteScript failed: %v", err)
	}
	if gotAuth != "Bearer sk-test-token" || gotTeam != "team_1" {
		t.Fatalf("unexpected headers: auth=%q team=%q", gotAuth, gotTeam)
	}
	if gotReq.Interpreter != "python3" || gotReq.ScriptPath != "scripts/check.py" || len(gotReq.Files) != 1 {
		t.Fatalf("unexpected request: %+v", gotReq)
	}
	if res.ExitCode != 0 || res.Stdout != "ok\n" || len(res.OutputFiles) != 1 || res.OutputFiles[0].ResourceID != "res_out_1" {
		t.Fatalf("unexpected result: %+v", res)
	}
	if len(space.registered) != 1 || space.gotTeamID != "team_1" || space.gotMax != maxSandboxOutputBytes {
		t.Fatalf("unexpected registration: count=%d team=%q max=%d", len(space.registered), space.gotTeamID, space.gotMax)
	}
}
