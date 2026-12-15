package task

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/transcription"
)

func TestSplitTranscriptionModelSelection(t *testing.T) {
	ch, m := SplitTranscriptionModelSelection("groq::whisper-large-v3")
	if ch != "groq" || m != "whisper-large-v3" {
		t.Fatalf("got (%q, %q), want (groq, whisper-large-v3)", ch, m)
	}
	ch, m = SplitTranscriptionModelSelection("beeftv::whisper-1")
	if ch != "" || m != "whisper-1" {
		t.Fatalf("official beeftv prefix should normalize to empty channelID, got (%q, %q)", ch, m)
	}
	ch, m = SplitTranscriptionModelSelection("whisper-1")
	if ch != "" || m != "whisper-1" {
		t.Fatalf("plain model should normalize to empty channelID, got (%q, %q)", ch, m)
	}
}

func TestCustomTranscriptionChannelEndToEndAndGuards(t *testing.T) {
	var seenAuth, seenHeader, seenModel, seenPath string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPath = r.URL.Path
		seenAuth = r.Header.Get("Authorization")
		seenHeader = r.Header.Get("X-Tenant")
		_ = r.ParseMultipartForm(4 << 20)
		seenModel = r.FormValue("model")
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"language": "zh",
			"segments": []any{
				map[string]any{"start": 0.0, "end": 1.8, "text": "第三方云端转写成功"},
			},
		})
	}))
	defer server.Close()

	cfgBytes, _ := json.Marshal(map[string]any{
		"channels": []any{
			map[string]any{
				"id":      "groq-asr",
				"baseUrl": server.URL + "/openai/v1",
				"apiKey":  "byok-asr-secret",
				"enabled": true,
				"headers": []any{map[string]any{"name": "X-Tenant", "value": "studio-a"}},
				"models":  []string{"whisper-large-v3", "text-only-llm"},
				"modelProfiles": []any{
					map[string]any{
						"model":                  "whisper-large-v3",
						"capability":             "",
						"supportedEndpointTypes": []string{"audio.transcriptions"},
					},
					map[string]any{
						"model":      "text-only-llm",
						"capability": "text",
					},
				},
			},
			map[string]any{
				"id":      "disabled-asr",
				"baseUrl": server.URL + "/v1",
				"apiKey":  "unused",
				"enabled": false,
				"models":  []string{"whisper-1"},
				"modelProfiles": []any{
					map[string]any{"model": "whisper-1", "supportedEndpointTypes": []string{"audio.transcriptions"}},
				},
			},
		},
	})
	readCfg := func() ([]byte, error) { return cfgBytes, nil }

	t.Run("ssrf blocks loopback when private upstreams disabled", func(t *testing.T) {
		t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
		if _, err := BindTranscriptionModelWithConfig(context.Background(), nil, readCfg, nil, "groq-asr::whisper-large-v3"); err == nil {
			t.Fatal("expected SSRF validation error when private upstreams disabled")
		}
	})

	t.Run("custom channel executes /v1/audio/transcriptions without official BeefTV", func(t *testing.T) {
		t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
		tokenID, err := BindTranscriptionModelWithConfig(context.Background(), nil, readCfg, nil, "groq-asr::whisper-large-v3")
		if err != nil {
			t.Fatalf("BindTranscriptionModelWithConfig failed: %v", err)
		}
		if tokenID != "" {
			t.Fatalf("custom ASR must not bind official ManagedTokenID, got %q", tokenID)
		}

		client, err := ResolveTranscriptionClientWithConfig(context.Background(), nil, readCfg, nil, "groq-asr::whisper-large-v3")
		if err != nil {
			t.Fatalf("ResolveTranscriptionClientWithConfig failed: %v", err)
		}
		wavPath := filepath.Join(t.TempDir(), "sample.wav")
		wavBytes := []byte("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\xbb\x00\x00\x00\xee\x02\x00\x02\x00\x10\x00data\x00\x00\x00\x00")
		if err := os.WriteFile(wavPath, wavBytes, 0o600); err != nil {
			t.Fatal(err)
		}
		transcript, err := client.Transcribe(context.Background(), wavPath, "zh")
		if err != nil {
			t.Fatalf("Transcribe failed: %v", err)
		}
		if seenPath != "/openai/v1/audio/transcriptions" || seenAuth != "Bearer byok-asr-secret" || seenHeader != "studio-a" || seenModel != "whisper-large-v3" {
			t.Fatalf("unexpected ASR HTTP request: path=%q auth=%q header=%q model=%q", seenPath, seenAuth, seenHeader, seenModel)
		}
		if len(transcript.Segments) != 1 || transcript.Segments[0].Text != "第三方云端转写成功" {
			t.Fatalf("unexpected transcript segments: %#v", transcript.Segments)
		}
	})

	t.Run("rejects disabled channel, non-transcription text/TTS model, and protected headers", func(t *testing.T) {
		t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
		if _, err := BindTranscriptionModelWithConfig(context.Background(), nil, readCfg, nil, "disabled-asr::whisper-1"); err == nil {
			t.Fatal("expected error for disabled custom ASR channel")
		}
		if _, err := BindTranscriptionModelWithConfig(context.Background(), nil, readCfg, nil, "groq-asr::text-only-llm"); err == nil {
			t.Fatal("expected error for non-transcription text model")
		}
		ttsCfg, _ := json.Marshal(map[string]any{
			"channels": []any{
				map[string]any{
					"id":      "tts-only",
					"baseUrl": server.URL + "/v1",
					"apiKey":  "k",
					"enabled": true,
					"models":  []string{"tts-1"},
					"modelProfiles": []any{
						map[string]any{"model": "tts-1", "capability": "audio"},
					},
				},
				map[string]any{
					"id":      "bad-headers",
					"baseUrl": server.URL + "/v1",
					"apiKey":  "k",
					"enabled": true,
					"headers": []any{map[string]any{"name": "Host", "value": "evil.example.com"}},
					"models":  []string{"whisper-1"},
					"modelProfiles": []any{
						map[string]any{"model": "whisper-1", "supportedEndpointTypes": []string{"audio.transcriptions"}},
					},
				},
			},
		})
		readStrict := func() ([]byte, error) { return ttsCfg, nil }
		if _, err := BindTranscriptionModelWithConfig(context.Background(), nil, readStrict, nil, "tts-only::tts-1"); err == nil {
			t.Fatal("expected pure TTS audio model without audio.transcriptions endpoint to be rejected")
		}
		if _, err := BindTranscriptionModelWithConfig(context.Background(), nil, readStrict, nil, "bad-headers::whisper-1"); err == nil {
			t.Fatal("expected protected Host header to be rejected by outbound.NormalizeOutboundHeaders")
		}
	})
}

type stubTranscriptionMediaOpener struct{ wavPath string }

func (o stubTranscriptionMediaOpener) Open(_ context.Context, _ string) (transcription.Media, io.ReadCloser, error) {
	f, err := os.Open(o.wavPath)
	return transcription.Media{MimeType: "audio/wav"}, f, err
}

func TestProcessTimelineTranscriptionWebModeResolvesPerUserCredential(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	var seenAuth, seenTeam, seenModel string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenAuth = r.Header.Get("Authorization")
		seenTeam = r.Header.Get("X-Beeftv-Team-Id")
		_ = r.ParseMultipartForm(4 << 20)
		seenModel = r.FormValue("model")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"text":"hello web","segments":[{"start":0,"end":1.2,"text":"hello web"}]}`))
	}))
	defer server.Close()

	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "test.db")), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	repo := repository.New(db)
	wavPath := filepath.Join(t.TempDir(), "sample.wav")
	wavBytes := []byte("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\xbb\x00\x00\x00\xee\x02\x00\x02\x00\x10\x00data\x00\x00\x00\x00")
	if err := os.WriteFile(wavPath, wavBytes, 0o600); err != nil {
		t.Fatal(err)
	}

	var resolvedUser, resolvedTeam string
	beef, err := beeftv.NewWebService(beeftv.WebOptions{
		Origin: server.URL,
		ResolveUserCredential: func(_ context.Context, userID, teamID string) (beeftv.Credential, error) {
			resolvedUser = userID
			resolvedTeam = teamID
			return beeftv.Credential{
				APIKey:       "sk-web-asr",
				BaseURL:      server.URL,
				AccountID:    userID,
				TokenID:      "2",
				ActiveTeamID: teamID,
			}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer beef.Close()

	lease := time.Now().Add(time.Minute)
	taskRow := &model.Task{
		ID:             "ts-web-1",
		UserID:         "beeftv:202",
		Type:           model.TaskTypeTimelineTranscription,
		Status:         model.TaskStatusRunning,
		LeaseOwner:     "worker-1",
		LeaseExpiresAt: &lease,
		Attempts:       1,
		InputJSON:      `{"model":"pro-whisper-1","managedTokenId":"2","managedTeamId":"team_studio_9","resourceId":"res-1","language":"zh"}`,
	}
	if err := db.Create(taskRow).Error; err != nil {
		t.Fatal(err)
	}
	err = ProcessTimelineTranscription(
		context.Background(),
		repo,
		beef,
		nil,
		nil,
		func() error { return nil },
		func(userID, baseURL string) *transcription.Executor {
			return &transcription.Executor{Media: stubTranscriptionMediaOpener{wavPath: wavPath}}
		},
		func(userID, taskID, msg, extra string) {},
		taskRow,
	)
	if err != nil {
		t.Fatalf("ProcessTimelineTranscription web mode: %v", err)
	}
	if resolvedUser != "beeftv:202" || resolvedTeam != "team_studio_9" {
		t.Fatalf("expected ResolveUserCredential(beeftv:202, team_studio_9), got (%q, %q)", resolvedUser, resolvedTeam)
	}
	if seenAuth != "Bearer sk-web-asr" || seenTeam != "team_studio_9" || seenModel != "pro-whisper-1" {
		t.Fatalf("unexpected web ASR request headers/model: auth=%q team=%q model=%q", seenAuth, seenTeam, seenModel)
	}
	var updated model.Task
	if err := db.First(&updated, "id = ?", "ts-web-1").Error; err != nil || updated.Status != model.TaskStatusSucceeded {
		t.Fatalf("expected task succeeded, got status=%q err=%v task=%+v", updated.Status, err, updated)
	}

	customRow := &model.Task{
		ID:             "ts-web-custom",
		UserID:         "beeftv:202",
		Type:           model.TaskTypeTimelineTranscription,
		Status:         model.TaskStatusRunning,
		LeaseOwner:     "worker-1",
		LeaseExpiresAt: &lease,
		Attempts:       1,
		InputJSON:      `{"model":"custom::whisper-1","resourceId":"res-1"}`,
	}
	if err := db.Create(customRow).Error; err != nil {
		t.Fatal(err)
	}
	_ = ProcessTimelineTranscription(
		context.Background(),
		repo,
		beef,
		nil,
		nil,
		func() error { return nil },
		func(userID, baseURL string) *transcription.Executor {
			return &transcription.Executor{Media: stubTranscriptionMediaOpener{wavPath: wavPath}}
		},
		func(userID, taskID, msg, extra string) {},
		customRow,
	)
	var customUpdated model.Task
	if err := db.First(&customUpdated, "id = ?", "ts-web-custom").Error; err != nil || customUpdated.Status != model.TaskStatusFailed {
		t.Fatalf("expected custom BYOK task rejected/failed in web mode, got status=%q err=%v", customUpdated.Status, err)
	}
}
